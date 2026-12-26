---
name: termium
description: Drive a termium browser session (headless Chromium shown live in a person's terminal) from the shell - open pages, read an accessibility snapshot, click, type, wait, screenshot, eval, show an HTML plan or report you wrote - or attach Puppeteer, Playwright or chrome-devtools-mcp to it. Use when asked to browse, test or check a web page with termium, or to use a browser while a person watches it in their terminal (tmux, herdr).
---

# termium for agents

termium runs a Chromium browser in a background **session**; a person's
terminal can attach to it and show the pages. You drive a session from the
shell without a terminal and without taking over the person's screen:
everything you do shows in their terminal as it happens (your actions are
also named in a note in the corner of the page, `agent: ...`).

Never run plain `termium`, `termium URL` or `termium attach` yourself: they
need an interactive terminal and take it over.

## Sessions

```sh
termium ls                          # running sessions; "attached" = a person is watching
termium start -s agent [URL]        # start a session with no terminal (returns once it's up)
termium kill agent                  # end a session you started
```

- `-s NAME` picks the session for every command (default: `default`, the
  person's usual one). Each session has its own browser profile.
- `termium start` is safe to repeat: on a running session it says
  `already running` and exits 0 (a URL opens in a new tab). A session of
  an older termium is "already running (… no agent control)": exit 0
  without a URL, 1 with one (it can't be opened there).
- The person can watch your session with `termium attach agent` in a
  pane of their own.

## Driving a page: snapshot, act by id, wait, verify

```sh
termium ctl -s agent open https://example.com/login --new-tab   # waits for the load
termium ctl -s agent snapshot              # accessibility tree, ids like [3:142@2]
termium ctl -s agent type 3:57@2 "ada@example.com"
termium ctl -s agent type 3:58@2 "hunter2" --submit                # Enter after
termium ctl -s agent wait text "Welcome"   # or: wait selector CSS | wait url PART | wait load
termium ctl -s agent text                  # read the result
termium ctl -s agent snapshot              # ids for the new page
```

Snapshot lines look like `- button "Sign in" [3:58@2] disabled`. An id is
`TAB:NODE@DOC`: it names its tab, so `click 3:58@2` acts on tab 3 whichever
tab is focused, and the document it was taken from (DOC). Ids stay valid
while the element exists in that document; once the tab (or a frame in
it) loads a new document they're stale (exit 1): take a new snapshot.
If a tab has crashed or hung, `open` puts a fresh tab in its place (a hung
one after about 15 s) and prints the new tab's number: use that one from
then on (after `--no-wait`, look in `tabs`).

| Command | Does |
| --- | --- |
| `tabs [--json]` | list tabs: id, title, url, space, tab, pane; `*` = focused |
| `open URL [--new-tab] [--background] [--no-wait]` | navigate the focused tab (or `--tab N`), or open a new tab; waits for the load (`--no-wait`: returns once it's on its way, whether or not it will load) |
| `select TAB` / `close [TAB] [--force]` | show and focus a tab / close it |
| `mute [TAB]` / `unmute [TAB]` | mute a tab's sound / unmute it (`tabs` shows `playing sound` or `muted`) |
| `snapshot [TAB]` | accessibility tree as text, with element ids |
| `hints [TAB]` | the clickable elements in view, each with a short label (`SA`, `F`...) and an id |
| `text [TAB]` | the page's readable text |
| `click ID` / `click LABEL` / `click --xy X,Y` | click an element (by id, or by a label from `hints`; or a point in CSS pixels); `--double`, `--right` |
| `type ID TEXT [--append] [--submit]` | (or `type LABEL TEXT`) replace a field's text; on a `<select>`, choose that option |
| `key KEY...` | press keys: `Enter`, `Tab`, `Escape`, `ctrl+a`, `shift+Tab`, `ArrowDown`, `a`, `shift+1` (types `!`), `+` |
| `scroll [ID] up\|down\|left\|right [PX]` | scroll the page (or the area under an element) |
| `shot [TAB] [-o FILE] [--full]` | save a PNG; prints its path (default: a temp file) |
| `eval JS [TAB]` | run JavaScript in the page (promises awaited); prints JSON |
| `wait load\|selector CSS\|text TEXT\|url PART [--gone]` | wait until it's there (or gone) |
| `dialog accept\|dismiss [TEXT]` | answer an alert/confirm/prompt/"Leave page?" |
| `picked [--wait]` | the element the person last picked (see below); `--wait`: the next one |
| `pick` | ask the person to pick an element in their terminal, and wait for it |
| `chromeless [on\|off\|toggle]` | hide or show termium's bars in the terminal (no argument: say which) |

Options: `--tab N` (`-t N`) for commands that act on a tab, `--json` for
machine-readable output, `--timeout SEC` (default 30). Exit status: 0 done,
1 failed (stale id, no such tab, page error, dialog in the way), 2 usage,
3 no such session, 4 timed out, 5 partly done (a `shot --full` of a page
over 40 megapixels: the top part saved). Errors go to stderr in one line.

`hints` is a quick alternative to `snapshot` for what's on screen: one
line per link, button or field in view, like `SA   link "Docs" ->
https://example.com/docs [3:57@2] at 120,48`. They're the labels the
person sees when they press the leader key (`Ctrl+B` by default), then
`o`, on the same view, so "click SA" means the same to both of you.
`click SA` clicks it (so does its id, at its centre: in a card with
buttons of its own, use the label), and `type SA TEXT` types into it. Each
tab has its own labels: after `hints 3`, say `click SA --tab 3` unless
tab 3 is the focused one. Labels, like ids, go stale when the tab loads a
new document. They also change when the page scrolls or
changes: take `hints` again before using one. `click LABEL` clicks where
`hints` found the element on top, and exits 1 if something else is there
now. Hints cover the page, its open shadow roots and same-origin frames;
an element made clickable only by a script's listener (no link, button,
role, tabindex or onclick) isn't listed: use `snapshot` or `click --xy`
for it.

## Showing your own HTML (plans, reports)

Write a plan, a diff summary or a report as HTML and show it to the person
in a pane beside the one they're on; their focus and keys stay where they
are:

```sh
termium ctl -s default show plan.html            # opens a pane beside the focused one
termium ctl -s default show plan.html            # again: updates that same pane
generate-report | termium ctl show - --name report   # HTML from stdin
```

- `show FILE` reuses the pane it opened for that file; `--name NAME` names
  the pane instead (the default name is the file, `stdin` for `-`), so
  `show v2.html --name plan` replaces what the `plan` pane showed.
- A shown file is reloaded whenever it changes: rewrite it and the pane
  updates (not while the person is typing in it or it shows a dialog; a
  reload loses whatever they typed into the page). It stops following the
  file if the pane goes elsewhere: `show` it again. A file the browser
  would download (a zip, say) isn't shown: exit 1. Relative links, images and stylesheets load next to the file;
  piped HTML (UTF-8) has no directory of its own, so inline them.
- Later panes go below the first, so the person's pane keeps its width;
  once they'd get too short, in a tab behind (the reply says so). Reuse a
  name rather than piling them up. A zoomed pane is unzoomed to show the
  new one beside it. `--down` puts the first one below instead of beside;
  `--new-tab` opens it in a tab behind the person's (`select TAB` shows it).
- The reply is the pane's tab (`--json`: plus `name` and `reused`); act on
  it with `--tab N` like any other. Close it with `close TAB`.
- The person's own session (`default`) is usually the one they're
  looking at: show there, unless you were asked to use another.

## Elements the person points at: pick, picked

The person can hand you an element: `Ctrl+B g` in their terminal turns on
pick mode (the element under the mouse is outlined; Esc cancels), and a
click picks it. That click never reaches the page. Its description goes to
their clipboard, to paste to you, and to `picked`:

```sh
termium ctl -s agent picked              # the last pick; --json for every field
termium ctl -s agent picked --wait       # wait for the next pick (--timeout SEC)
termium ctl -s agent pick --timeout 120  # turn pick mode on for them, wait for their click
termium ctl -s agent click 3:142@2       # its id works like a snapshot's
```

```text
Picked in termium: button "Sign in" [3:142@2]
page: https://example.com/login
selector: #login > button:nth-of-type(2)
text: Sign in
html: <button class="primary" type="submit">Sign in</button>
act on it: termium ctl -s agent click 3:142@2 (or type 3:142@2 TEXT)
```

The id works with `click`, `type` and `scroll` as a snapshot's does, until
the page loads a new document (then `picked` adds `stale`: take a
snapshot). `--json` gives `tab`, `ref`, `url`, `title`, `role`, `name`,
`tag`, `selector`, `text`, `html` (both trimmed; a field's value is never
included) and `at`, plus `frame` (the frame's address) for an element in
an iframe and `shadow` when the selector is inside a shadow root. `pick`
needs an attached terminal; the person pressing Esc is exit 1, and its
`--timeout` turns pick mode off again (exit 4). Nothing picked yet is exit 1.
Elements in a cross-site frame can't be picked (as in a snapshot). While
the person is picking they count as busy (see Limits).

## The DevTools endpoint (Puppeteer, Playwright, chrome-devtools-mcp)

Every session's browser also listens for DevTools clients on loopback:

```sh
termium devtools -s agent            # http://127.0.0.1:PORT
termium devtools -s agent --json     # {name, pid, browserURL, webSocketDebuggerUrl}
```

Use it instead of ctl when you need network or console access, request
interception, file uploads, performance traces, or an existing script.

- chrome-devtools-mcp: `npx chrome-devtools-mcp@latest --browser-url=http://127.0.0.1:PORT`
  (for Claude Code: `claude mcp add termium -- npx chrome-devtools-mcp@latest --browser-url=http://127.0.0.1:PORT`)
- Playwright: `const browser = await chromium.connectOverCDP("http://127.0.0.1:PORT");`
  then `const page = await browser.contexts()[0].newPage();`
- Puppeteer: `const browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:PORT", defaultViewport: null });`
  and finish with `await browser.disconnect()`. Never `browser.close()`:
  it quits the session's browser.

Pages you create appear as tabs in termium (focused, so the person sees
them); pages you close disappear. termium sizes pages to the person's
panes: leave the viewport alone (`defaultViewport: null`). An override you
set (`setViewport`, Puppeteer's default 800x600) holds while you're
connected, shown stretched in termium, and is undone when you disconnect.
The port changes each time the session starts: ask `termium devtools`.

## With a person watching

- Prefer your own session (`termium start -s agent`) or your own tab
  (`open --new-tab`). Don't navigate, close or type into tabs you didn't
  open unless asked; `tabs` shows which one the person has focused (`*`).
- Say what you're about to do before anything destructive or hard to undo
  (submitting, buying, deleting, sending, logging out), and ask first.
- The default session holds the person's logins: act as them only as asked.
- Don't `kill` a session you didn't start, and don't call `Browser.close`.

## Limits

- Snapshots include same-site iframes, not cross-site ones (separate
  processes), nor canvas content: use `shot` and `click --xy`, or the
  DevTools endpoint.
- `--xy` takes CSS pixels of the page's viewport (`eval "[innerWidth,
  innerHeight]"`); a `shot` is in device pixels (`devicePixelRatio` times).
- A page showing a JavaScript dialog blocks other commands on it until
  `dialog accept` or `dismiss`.
- No file uploads or downloads in ctl (downloads land in the person's
  download directory); use the DevTools endpoint for uploads.
- Pages opened while no terminal is attached (after `termium start`, say)
  are 1280x800 CSS pixels (device pixels too, unless the session was
  started with `--scale`). A page that was shown in a terminal keeps that pane's size
  and pixel ratio after the terminal detaches (on a HiDPI terminal, a
  small viewport at 2x, say): check `eval "[innerWidth, innerHeight,
  devicePixelRatio]"` rather than assuming. When a person attaches, pages
  take their pane sizes.
- The person at the terminal comes first. While they're busy (editing
  the address, answering a prompt or dialog, reading help, picking an
  element, or typing: for
  a moment after each key), `select` waits, and `open` (navigating),
  `click`, `type`, `key`, `scroll`, `close` and `dialog` wait if they'd
  act on the tab they're on; past `--timeout` that's exit 4 and nothing
  was done. `open --new-tab` then opens the tab in the background and says
  so (`background` in `--json`); so do tabs other DevTools clients open
  (except that a `window.open` run in the page they're on opens in front
  if they're only typing in it: it could be their own key that did it).
  Every command takes `--tab N` to act on another tab without showing it.
  `eval` isn't held back: it runs in the page as is, so don't use it to
  act on the person's tab while they're busy.
- Commands that act (open, select, close, click, type, key, scroll, show) run
  one at a time per session, in order: several agents (or parallel calls)
  never interleave their typing. `--timeout` counts from when the session
  gets the command, waiting included; one whose time runs out while it
  waits its turn exits 4 at once and is never run. One that has started
  stops itself at its timeout and says how far it got ("pressed 23 of 50
  keys"); if the page was still handling input it had already received
  (a slow click handler), exit 4 says that input went to the page, and the
  next acting command waits until the page is done with it (up to 10 s). `type` succeeds only if the element ends up holding exactly the
  text asked for (or, with `--append`, its old text plus that); a field
  that cuts it (`maxlength`), changes or rejects it is exit 1, saying
  what it holds. `--submit` submits only that element's own form (or
  presses Enter in it), only if the text is right and the element still
  has focus; otherwise exit 1, not submitted. `dialog` doesn't wait its
  turn: it can answer a dialog an `open`, `click`, `key` or `type`
  (`--submit`) is stopped on (they return as soon as the page shows one,
  with `dialog` in the reply). A disabled option (or one in a disabled
  group) isn't chosen (exit 1).
- `click ID` clicks only if the element itself is under its centre (looked
  up from the top of the page, through frames): if something covers it (a
  banner, an overlay, one over its frame), it's exit 1 naming the cover,
  and nothing is clicked.
- An id is good only for the document its snapshot saw: once the page (or
  a frame in it) loads a new document, its ids are stale (exit 1, "take a
  new snapshot"), even if the same number shows up again.
- `shot` files are readable only by you. `shot --full` captures the whole
  page, in tiles if it's tall, up to 40 megapixels (about 29000 px of a
  1380 px wide page; exit 5 beyond: the top part, said on stderr).
- `close` never asks the person anything: a tab that may have unsaved
  changes isn't closed (exit 1, says so); `close --force` discards them.
- A session still starting (opening its tabs after a restart) makes a
  command wait for it, up to `--timeout` (then exit 4, "still starting").
- In a session's first seconds, Helium's content blocker may abort a
  DevTools client's first navigation (`net::ERR_ABORTED`): retry it
  (`termium ctl open` retries by itself).
- The endpoint has no authentication: while the session runs, any program
  on this machine can connect to it.
